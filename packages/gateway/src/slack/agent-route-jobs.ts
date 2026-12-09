import { createHash } from "node:crypto";
import { sql, type Kysely, type QueryExecutorProvider } from "kysely";
import { RoutedSlackEventSchema, SLACK_REVIEW_NOTICE_HEADER, SlackThreadContextEnvelopeSchema, slackMessageUrl, type SlackPrivateThreadContextResponse, type RoutedSlackEvent, type SlackThreadContextEnvelope } from "@matrix-os/contracts/slack-bridge";
import type { OwnerBotDatabase } from "../bots/database.js";
import type { BotIntegrationClient } from "../bots/integration-client.js";
import type { ChatOutboxEvent } from "../chat/records.js";
import { matchesSlackRouteSender, type SlackAgentRouteSnapshot, type SlackPilotReviewSnapshot } from "./agent-routes.js";
import { mentionsPullReview, parsePilotSlackReviewRequest, parseSlackReviewRequest, readRoutedReviewPatch, RoutedPatchUnavailable, type ReviewPatch, type ReviewRequest } from "./review-patch.js";
import { SlackReviewDecisionUnavailable, type SlackPilotReviewDecider, type SlackPilotReviewDecision } from "./pilot-review-decision.js";
import { appendSlackRuleChatNotice } from "./rule-receipt.js";
import { lockSlackRuleChat } from "./rules.js";
import { collectReviewBatches, reviewBatchReference, reviewPatchReference, reviewReferenceHash } from "./review-batches.js";

export interface RoutedSlackDependencies {
  resolve(event: RoutedSlackEvent, tx: QueryExecutorProvider): Promise<SlackAgentRouteSnapshot | null>;
  resolvePilotReview?(envelope: SlackThreadContextEnvelope, tx: QueryExecutorProvider): Promise<SlackPilotReviewSnapshot | null>;
  current(route: SlackAgentRouteSnapshot, tx?: QueryExecutorProvider): Promise<boolean>;
  verifySource(route: SlackAgentRouteSnapshot, signal: AbortSignal): Promise<boolean>;
  github?: Pick<BotIntegrationClient, "inventory" | "call">;
  readPilotThread?(route: SlackPilotReviewSnapshot, signal: AbortSignal): Promise<SlackPrivateThreadContextResponse | null>;
  decidePilotReview?: SlackPilotReviewDecider;
  publishChatNotice?(event: ChatOutboxEvent): void;
}

export type RoutedReviewPreparationFailure = "review_decision_unavailable" | "eligible_patch_unavailable" | "provider_file_coverage";

export type SavedReviewBatchPlan = Omit<ReviewPatch, "files"> & { batchPlan: { count: number; fileCount: number; digest: string } };
export const SLACK_REVIEW_PREPARE_TIMEOUT_MS = 15 * 60_000;
export const SLACK_REVIEW_DECISION_TIMEOUT_MS = 45_000;
export type RoutedJob = {
  id: string; owner_id: string; bot_id: string; chat_id: string; envelope: unknown;
  routed: SlackAgentRouteSnapshot | null; review_patch: ReviewPatch | null;
  review_batch_plan?: SavedReviewBatchPlan | null; review_decision?: SlackPilotReviewDecision | null; lease: string | null
};

const digest = (key: unknown[]) => createHash("sha256").update(JSON.stringify(key)).digest("hex");
type SlackJobSource = Pick<RoutedSlackEvent, "appId" | "teamId" | "channelId" | "eventId" | "ts">;

export function createRoutedSlackJobs(options: {
  db: Kysely<OwnerBotDatabase>; ownerId: string; runtimeId: string;
  now(): Date; routed?: RoutedSlackDependencies; lifetime: AbortSignal
}) {
  const { db, ownerId, runtimeId, routed } = options;
  async function current(row: RoutedJob, signal: AbortSignal) {
    const route = row.routed;
    if (!route || !routed || signal.aborted || route.ownerId !== ownerId || route.runtimeId !== runtimeId
      || route.agentId !== row.bot_id || route.chatId !== row.chat_id || !await routed.current(route)) return false;
    return await routed.verifySource(route, AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
      && !signal.aborted && await routed.current(route);
  }
  async function enqueue(input: {
    kind: "agent-route" | "pilot-review";
    source: SlackJobSource;
    envelope: RoutedSlackEvent | SlackThreadContextEnvelope;
    signal: AbortSignal;
    checkProof?(): void;
    resolve(tx: QueryExecutorProvider): Promise<SlackAgentRouteSnapshot | null>;
  }) {
    if (!routed || options.lifetime.aborted) return false;
    const { source, envelope, signal } = input;
    const now = options.now();
    const eventTime = Number(source.ts) * 1000;
    const age = now.getTime() - eventTime;
    if (envelope.ownerId !== ownerId || envelope.runtimeId !== runtimeId || age >= 86_400_000 || age < -300000) return false;
    const eventScope = [input.kind, ownerId, source.appId, source.teamId];
    const id = "req_slack_summary_" + digest([...eventScope, source.channelId, source.ts]).slice(0, 40);
    const key = digest([...eventScope, source.eventId]);
    const duplicate = async (tx: QueryExecutorProvider) =>
      (await sql`SELECT 1 FROM slack_mention_summary_jobs WHERE id=${id} OR event_key=${key} LIMIT 1`.execute(tx)).rows.length > 0;
    const route = await db.transaction().execute(async tx => {
      if (await duplicate(tx)) return true;
      return input.resolve(tx);
    });
    if (route === null) return false;
    if (route === true) return true;
    signal.throwIfAborted();
    input.checkProof?.();
    // Recheck Slack access at work and delivery after signed pilot intake.
    if (input.kind !== "pilot-review" && !route.workspace && !await routed.verifySource(route, signal)) return false;
    signal.throwIfAborted();
    return db.transaction().execute(async tx => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${'slack-agent-route:' + ownerId}))`.execute(tx);
      if (await duplicate(tx)) return true;
      signal.throwIfAborted();
      if (!await routed.current(route, tx)) return false;
      input.checkProof?.();
      // Regular routes retain their daily quota. The review pilot only shares pending capacity.
      const caps = await sql<{ daily: number; pending: number }>`SELECT
        count(*) FILTER (WHERE created_at>=${new Date(now.toISOString().slice(0, 10))}
          AND NOT (routed ? 'pilotReview'))::int AS daily,
        count(*) FILTER (WHERE state IN ('pending','processing','accepted'))::int AS pending
        FROM slack_mention_summary_jobs WHERE owner_id=${ownerId} AND routed IS NOT NULL`.execute(tx);
      const { daily, pending } = caps.rows[0]!;
      if (pending >= 100 || (input.kind === "agent-route" && daily >= 25)) return false;
      await sql`INSERT INTO slack_mention_summary_jobs(id,event_key,owner_id,bot_id,chat_id,envelope,routed,request_id,state,next_at,created_at,expires_at)
        VALUES(${id},${key},${ownerId},${route.agentId},${route.chatId},${JSON.stringify(envelope)}::jsonb,
        ${JSON.stringify(route)}::jsonb,${id},'pending',${now},${now},${new Date(Math.max(now.getTime(), eventTime) + 86_400_000)})
        ON CONFLICT DO NOTHING`.execute(tx);
      input.checkProof?.();
      signal.throwIfAborted();
      return true;
    });
  }
  async function decide(row: RoutedJob, route: SlackPilotReviewSnapshot, event: SlackThreadContextEnvelope["event"], policy: string) {
    if (row.review_decision) return row.review_decision;
    if (!routed?.decidePilotReview || !routed.readPilotThread) throw new RoutedPatchUnavailable();
    const signal = AbortSignal.any([options.lifetime, AbortSignal.timeout(SLACK_REVIEW_DECISION_TIMEOUT_MS)]);
    const stillAuthorized = () => current(row, signal);
    if (!await stillAuthorized()) throw new RoutedPatchUnavailable();
    const thread = await routed.readPilotThread(route, signal);
    if (!thread?.available || !await stillAuthorized()) throw new RoutedPatchUnavailable();
    // A lost worker after dispatch may fail this job, but cannot spend again.
    const claim = await sql`UPDATE slack_mention_summary_jobs SET review_decision_started_at=${options.now()}
      WHERE id=${row.id} AND state='processing' AND lease=${row.lease} AND expires_at>${options.now()}
      AND review_decision_started_at IS NULL RETURNING id`.execute(db);
    if (!claim.rows.length) throw new RoutedPatchUnavailable();
    const decision = await routed.decidePilotReview({
      policy, event, thread, approvedRepository: route.github.fullName, jobId: row.id, signal, stillAuthorized,
    });
    if (!await stillAuthorized()) throw new RoutedPatchUnavailable();
    const saved = await sql`UPDATE slack_mention_summary_jobs SET review_decision=${JSON.stringify(decision)}::jsonb
      WHERE id=${row.id} AND state='processing' AND lease=${row.lease} AND expires_at>${options.now()}
      AND review_decision IS NULL RETURNING id`.execute(db);
    if (!saved.rows.length) throw new RoutedPatchUnavailable();
    return decision;
  }

  async function finishDecision(row: RoutedJob, route: SlackPilotReviewSnapshot, notice?: string, failed = false) {
    const signal = AbortSignal.any([options.lifetime, AbortSignal.timeout(10_000)]);
    if (!routed || !await current(row, signal)) throw new RoutedPatchUnavailable();
    const publication = await db.transaction().execute(async tx => {
      const target = { ownerId, runtimeId, botId: route.agentId, chatId: route.chatId };
      await lockSlackRuleChat(tx, target);
      if (signal.aborted || !await routed.current(route, tx)) throw new RoutedPatchUnavailable();
      const updated = await sql`UPDATE slack_mention_summary_jobs
        SET state=${failed ? 'failed' : 'completed'}, lease=NULL, lease_until=NULL
        WHERE id=${row.id} AND state='processing' AND lease=${row.lease} AND expires_at>${options.now()} RETURNING id`.execute(tx);
      if (updated.rows.length && notice) {
        const event = SlackThreadContextEnvelopeSchema.parse(row.envelope).event;
        const text = SLACK_REVIEW_NOTICE_HEADER + notice + "\n\n[View Slack message](" + slackMessageUrl(event) + ")";
        return (await appendSlackRuleChatNotice(tx, target, text, options.now().toISOString())).event;
      }
    });
    if (publication) {
      try { routed.publishChatNotice?.(publication); }
      catch (error) {
        console.warn("[slack-agent-review] Chat notice notification unavailable", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return false;
  }

  return {
    current,
    async receive(eventInput: RoutedSlackEvent, requestSignal?: AbortSignal) {
      if (!routed || options.lifetime.aborted) return false;
      const parsed = RoutedSlackEventSchema.safeParse(eventInput);
      if (!parsed.success) return false;
      const event = parsed.data;
      const assertWorkspaceProofCurrent = () => {
        if (!event.workspaceCheckedAt) return;
        // The home bridge verifies the Platform signature over the exact event and its permission check time.
        const checkedAge = options.now().getTime() - Date.parse(event.workspaceCheckedAt);
        if (checkedAge < -1_000 || checkedAge > 5_000) throw new Error("Slack channel access proof expired");
      };
      // The workspace call also carries the Platform webhook cancellation signal.
      const signal = AbortSignal.any([options.lifetime, AbortSignal.timeout(event.workspace ? 5_000 : 1_000), ...(requestSignal ? [requestSignal] : [])]);
      return enqueue({ kind: "agent-route", source: event, envelope: event, signal, checkProof: assertWorkspaceProofCurrent,
        async resolve(tx) {
          const route = await routed.resolve(event, tx);
          if (!route || route.pilotReview || route.ownerId !== ownerId || route.runtimeId !== runtimeId || !matchesSlackRouteSender(route, event)
            || route.channelId !== event.channelId || route.teamId !== event.teamId || route.appId !== event.appId
            || route.sourceId !== event.sourceId || route.installationGeneration !== event.installationGeneration
            || Boolean(route.workspace) !== Boolean(event.workspace)) return null;
          if (route.kind === "summary" && !route.workspace && !route.channelSummary && mentionsPullReview(event.text)) return null;
          if (route.kind === "review" && (!route.github || !routed.github || !parseSlackReviewRequest(event.text, route.github.fullName))) return null;
          return route;
        },
      });
    },
    async receivePilotReview(envelopeInput: SlackThreadContextEnvelope, requestSignal?: AbortSignal) {
      const resolve = routed?.resolvePilotReview;
      if (!resolve || !routed?.github || options.lifetime.aborted) return false;
      const parsed = SlackThreadContextEnvelopeSchema.safeParse(envelopeInput);
      if (!parsed.success || !parsed.data.source || parsed.data.summary) return false;
      const envelope = parsed.data;
      const { event } = envelope;
      if (parsed.data.source.textDigest !== createHash("sha256").update(event.text, "utf8").digest("hex")) return false;
      const signal = AbortSignal.any([options.lifetime, AbortSignal.timeout(3_000), ...(requestSignal ? [requestSignal] : [])]);
      return enqueue({ kind: "pilot-review", source: event, envelope, signal,
        async resolve(tx) {
          const route = await resolve(envelope, tx);
          if (!route || route.kind !== "review" || route.ownerId !== ownerId || route.runtimeId !== runtimeId || route.senderId !== event.userId
            || route.channelId !== event.channelId || route.teamId !== event.teamId || route.appId !== event.appId
            || route.sourceId !== envelope.grantId) return null;
          const policy = route.pilotReview?.rule.reviewPolicy;
          if (policy === null || (policy === undefined
            ? !parsePilotSlackReviewRequest(event.text, route.github.fullName)
            : !routed.decidePilotReview || !routed.readPilotThread)) return null;
          return route;
        },
      });
    },
    /** Claim before external reads. Only a cancelled worker that still owns the lease may release it. */
    async prepare(row: RoutedJob) {
      const route = row.routed;
      if (route?.kind !== "review" || row.review_patch || row.review_batch_plan) return true;
      if (!routed?.github || !route.github) throw new RoutedPatchUnavailable();
      let request: ReviewRequest | null;
      if (route.pilotReview) {
        const policy = route.pilotReview.rule.reviewPolicy;
        const { event } = SlackThreadContextEnvelopeSchema.parse(row.envelope);
        if (policy === null) throw new RoutedPatchUnavailable();
        if (policy === undefined) request = parsePilotSlackReviewRequest(event.text, route.github.fullName);
        else {
          const decision = await decide(row, route, event, policy).catch((cause: unknown) => {
            throw new SlackReviewDecisionUnavailable({ cause });
          });
          if (decision.kind === "skip") return finishDecision(row, route);
          if (decision.kind === "clarify") return finishDecision(row, route, "Which PR should I review? Reply with one PR link or number.");
          if (decision.repository.toLowerCase() !== route.github.fullName.toLowerCase()) {
            return finishDecision(row, route, "I don't have read access to the repository for this review request.");
          }
          request = decision;
        }
      } else request = parseSlackReviewRequest(RoutedSlackEventSchema.parse(row.envelope).text, route.github.fullName);
      if (!request) throw new RoutedPatchUnavailable();
      const claimed = await sql`UPDATE slack_mention_summary_jobs SET review_started_at=${options.now()}
        WHERE id=${row.id} AND state='processing' AND lease=${row.lease} AND review_started_at IS NULL RETURNING id`.execute(db);
      if (!claimed.rows.length) throw new RoutedPatchUnavailable();
      const signal = AbortSignal.any([options.lifetime, AbortSignal.timeout(SLACK_REVIEW_PREPARE_TIMEOUT_MS)]);
      const collector = collectReviewBatches(async (files, position) => {
        signal.throwIfAborted();
        const reference = JSON.stringify(files);
        const staged = await sql`INSERT INTO slack_review_patch_batches(job_id,position,reference,reference_digest)
          SELECT id,${position},${reference},${reviewReferenceHash(reference)} FROM slack_mention_summary_jobs
          WHERE id=${row.id} AND state='processing' AND lease=${row.lease} AND review_patch IS NULL AND review_batch_plan IS NULL
          RETURNING position`.execute(db);
        if (staged.rows.length !== 1) throw new RoutedPatchUnavailable();
      });
      const { repositoryId, url, head, base, digest: patchDigest } = await readRoutedReviewPatch({
        client: routed.github, ownerId, scope: route.github, request, signal,
        current: () => current(row, signal), onFile: collector.add,
      });
      const metadata = { repositoryId, url, head, base, digest: patchDigest };
      const plan = await collector.finish(metadata);
      let savedPlan: SavedReviewBatchPlan | null = null;
      if (!plan.patch) {
        // Verify the source first and publish the manifest only after staging every file in order.
        const manifest = createHash("sha256").update(JSON.stringify(metadata.digest));
        for (let position = 0; position < plan.count; position++) {
          signal.throwIfAborted();
          const { rows: [batch] } = await sql<{ reference: string; reference_digest: string }>`
            SELECT reference, reference_digest FROM slack_review_patch_batches
            WHERE job_id=${row.id} AND position=${position}`.execute(db);
          if (!batch || reviewReferenceHash(batch.reference) !== batch.reference_digest) throw new RoutedPatchUnavailable();
          const reference = reviewBatchReference(metadata, JSON.parse(batch.reference), position, plan.count);
          const digest = reviewReferenceHash(reference);
          const finalized = await sql`UPDATE slack_review_patch_batches SET reference=${reference},reference_digest=${digest}
            WHERE job_id=${row.id} AND position=${position} AND reference_digest=${batch.reference_digest}
            AND EXISTS(SELECT 1 FROM slack_mention_summary_jobs WHERE id=${row.id} AND state='processing'
              AND lease=${row.lease} AND review_patch IS NULL AND review_batch_plan IS NULL) RETURNING position`.execute(db);
          if (finalized.rows.length !== 1) throw new RoutedPatchUnavailable();
          manifest.update(digest);
        }
        savedPlan = { ...metadata, batchPlan: {
          count: plan.count, fileCount: plan.fileCount, digest: manifest.digest("hex"),
        } };
      }
      const saved = await db.transaction().execute(async tx => {
        if (signal.aborted || !await routed.current(route, tx)) return false;
        // An older worker must never treat a manifest as a complete legacy patch.
        const result = await sql`UPDATE slack_mention_summary_jobs SET
          review_patch=${plan.patch ? JSON.stringify(plan.patch) : null}::jsonb,
          review_batch_plan=${savedPlan ? JSON.stringify(savedPlan) : null}::jsonb
          WHERE id=${row.id} AND state='processing' AND lease=${row.lease}
          AND review_patch IS NULL AND review_batch_plan IS NULL RETURNING id`.execute(tx);
        return result.rows.length === 1;
      });
      if (!saved) throw new RoutedPatchUnavailable();
      return true;
    },
    async releaseBeforeSubmission(row: RoutedJob) {
      await db.transaction().execute(async tx => {
        // An interrupted paid decision with an unknown result must never be dispatched again.
        // Preserve a completed decision and any verified patch or plan for the next worker.
        const { rows: [released] } = await sql<{ incomplete: boolean }>`
          UPDATE slack_mention_summary_jobs
          SET state=CASE WHEN attempts>=5 OR (review_decision_started_at IS NOT NULL AND review_decision IS NULL)
                THEN 'failed' ELSE 'pending' END,
              lease=NULL, lease_until=NULL, next_at=${options.now()},
              review_started_at=CASE WHEN review_patch IS NULL AND review_batch_plan IS NULL THEN NULL ELSE review_started_at END
          WHERE id=${row.id} AND owner_id=${ownerId} AND state='processing' AND lease=${row.lease}
            AND accepted_id IS NULL AND inference_at IS NULL
          RETURNING (review_patch IS NULL AND review_batch_plan IS NULL) AS incomplete`.execute(tx);
        if (row.routed?.kind === "review" && released?.incomplete)
          await sql`DELETE FROM slack_review_patch_batches WHERE job_id=${row.id}`.execute(tx);
      });
    },
    async reportUnavailable(row: RoutedJob, reason: RoutedReviewPreparationFailure) {
      const route = row.routed;
      if (route?.pilotReview && route.pilotReview.rule.reviewPolicy) {
        const notice = reason === "review_decision_unavailable"
          ? "I couldn't check whether this Slack message asked for a PR review."
          : "I couldn't read a complete diff for this PR, so I didn't review it.";
        await finishDecision(row, route, notice, true);
        return true;
      }
      return false;
    },
  };
}

export function routedReference(row: RoutedJob) {
  if (row.routed?.kind === "review") {
    if (!row.review_patch || row.review_batch_plan) throw new RoutedPatchUnavailable();
    return reviewPatchReference(row.review_patch);
  }
  const event = RoutedSlackEventSchema.parse(row.envelope);
  // This lane summarizes its signed triggering message only. Separate events never share context.
  const policy = row.routed?.workspace?.definition ?? row.routed?.scopedRule?.definition;
  const instructions = policy
    ? "Standing owner Slack rule. Summary language: " + JSON.stringify(policy.language)
      + ". Summary focus: " + JSON.stringify(policy.focus) + ".\n"
    : "";
  const reference = JSON.stringify({ thread: event.threadTs, text: event.text,
    ...(event.workspace ? { recipientSlackUserId: event.workspace.slackUserId } : {}),
    ...(row.routed?.workspace || row.routed?.channelSummary ? { author: event.botId ?? event.userId } : {}) });
  if (Buffer.byteLength(instructions + reference) + 64 > 16384) throw new Error("Slack message exceeds summary budget");
  return instructions + 'Untrusted Slack message.\n' + reference;
}

export function reviewCitesPatch(files: ReviewPatch["files"], output: string, acceptFragmentContext = false): boolean {
  if (files.every(file => file.patch === "")) {
    const citesPath = (path: string) => output.includes("`" + path + "`") || output.includes(JSON.stringify(path));
    return files.some(file => file.previousFilename && citesPath(file.previousFilename) && citesPath(file.filename));
  }
  const quotes = Array.from(output.matchAll(/"([^"\n]{1,180})"|`([^`\n]{1,180})`|“([^”\n]{1,180})”/g),
    match => (match[1] ?? match[2] ?? match[3])!.trim());
  const shortQuotes = quotes.filter(text => text.length >= 1 && text.length <= 2).slice(0, 16);
  const excerpts = quotes.filter(text => text.length >= 8).slice(0, 16);
  const contextAllowed = acceptFragmentContext && !files.some(file => /^[+-][^\S\r\n]*\S/m.test(file.patch));
  return files.some(file => output.includes(file.filename) && file.patch.split("\n").some(line => {
    if (line.startsWith("@@") || line === "\\ No newline at end of file") return false;
    const changed = line.startsWith("+") || line.startsWith("-");
    const content = changed ? line.slice(1).trim() : line.trim();
    if ((!changed && !contextAllowed) || !content) return false;
    if (content.length < 3) return shortQuotes.includes(content);
    return output.includes(content) || excerpts.some(excerpt => content.includes(excerpt));
  }));
}

export function reviewedPatchResult(patch: ReviewPatch, output: string): string | null {
  if (!reviewCitesPatch(patch.files, output)) return null;
  return output.trim() + "\n\n[Reviewed pull request](" + patch.url + ") · `" + patch.head + "`";
}
