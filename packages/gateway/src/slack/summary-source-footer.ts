import {
  RoutedSlackEventSchema,
  SlackEnrolledEventSourceSchema,
  SlackThreadContextEnvelopeSchema,
  slackMessageUrl,
} from "@matrix-os/contracts/slack-bridge";
import { sql, type QueryExecutorProvider } from "kysely";
import { z } from "zod/v4";
import type { SavedReviewBatchPlan } from "./agent-route-jobs.js";

const BatchSources = z.array(SlackEnrolledEventSourceSchema).max(32);

/** Called after the private publication fence, under the same Chat lock. */
export async function slackSummarySourceFooter(
  db: QueryExecutorProvider, ownerId: string, chatId: string, requestId: string,
): Promise<string | undefined> {
  if (!requestId.startsWith("req_slack_summary_")) return;
  const { rows: [job] } = await sql<{ envelope: unknown; sources: unknown; kind: string | null; pilot_review: boolean | null }>`
    SELECT envelope, sources, to_jsonb(job)->'routed'->>'kind' AS kind,
      to_jsonb(job)->'routed' ? 'pilotReview' AS pilot_review
    FROM slack_mention_summary_jobs job
    WHERE owner_id = ${ownerId} AND chat_id = ${chatId} AND request_id = ${requestId}
  `.execute(db);
  if (!job || (job.kind === "review" && !job.pilot_review)) return;

  const routed = job.kind === "summary" ? RoutedSlackEventSchema.safeParse(job.envelope) : undefined;
  const pilot = job.kind === null || job.pilot_review ? SlackThreadContextEnvelopeSchema.safeParse(job.envelope) : undefined;
  const trigger = routed?.data ?? pilot?.data?.event;
  if (!trigger) return;

  // Coalescing retains signed source receipts for the same channel and thread.
  // Ignore timestamps from message text or fetched thread context.
  const sources = [trigger, ...(pilot?.data?.source ? BatchSources.safeParse(job.sources).data ?? [] : [])];
  const urls = [...new Set(sources.map(({ ts, threadTs }) => slackMessageUrl({
    teamId: trigger.teamId, channelId: trigger.channelId, ts, threadTs,
  })))];
  return urls.length === 1
    ? `\n\n[View Slack message](${urls[0]})`
    : "\n\n" + urls.map((url, index) => `[Slack message ${index + 1}](${url})`).join(" · ");
}

/** Final publication fence, distinct from admission before any work is complete. */
export async function lockSlackReviewPublication(db: QueryExecutorProvider, ownerId: string, chatId: string, requestId: string):
Promise<{ batch?: { jobId: string; plan: SavedReviewBatchPlan } } | null> {
  if (!requestId.startsWith("req_slack_summary_")) return {};
  const { rows: [job] } = await sql<{ id: string; plan: SavedReviewBatchPlan | null }>`
    SELECT id, to_jsonb(job)->'review_batch_plan' AS plan
    FROM slack_mention_summary_jobs job WHERE owner_id=${ownerId} AND chat_id=${chatId} AND request_id=${requestId}
    AND expires_at>now() AND state IN ('processing','accepted','completed') FOR SHARE`.execute(db);
  if (!job) return null;
  if (!job.plan) return {}; // The existing rule fence owns non-batch authorization.
  const { count } = job.plan.batchPlan;
  const { rows } = await sql`SELECT 1 FROM slack_review_patch_batches WHERE job_id=${job.id}
    HAVING count(*)=${count} AND count(result)=${count}
    AND count(inference_at)=${count} AND min(position)=0 AND max(position)=${count - 1}`.execute(db);
  return rows.length === 1 ? { batch: { jobId: job.id, plan: job.plan } } : null;
}
