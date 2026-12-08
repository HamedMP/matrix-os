import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Kysely } from "kysely";
import { SLACK_CHECKLIST_MAX_EDITS, SLACK_CHECKLIST_MIN_EDIT_MS, SLACK_PROMPT_COPY, SlackProgressRequestSchema, type SlackProgressRequest } from "@matrix-os/contracts";
import { authorizeSlackDestination } from "./destination-authority.js";
import { decryptSlackToken } from "./security.js";
import { ActorIdSchema, type SlackBlock } from "./types.js";
import { SlackApiError, SlackApiRateLimitError } from "./api.js";
import { SLACK_ROUTES_FLAG, type MessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import type { SlackAppRouteOptions } from "./routes.js";

export interface SlackProgressDatabase {
  slack_progress_messages: { app_id: string; team_id: string; event_id: string; message_ts: string | null; state: "posting" | "posted" | "failed";
    edits: number; last_edit_at: Date | string; created_at: Date | string };
  slack_interaction_prompts: { token_hash: string; app_id: string; team_id: string; event_id: string; channel_id: string; message_ts: string | null;
    requester_slack_user: string; owner_id: string; kind: "approval" | "opt_in"; chat_id: string; run_id: string; approval_id: string;
    state: "pending" | "deciding" | "decided"; decision: "approve" | "decline" | "opt_in" | "skip" | null; lease_until: Date | string | null;
    /** Names the one relay attempt that may settle a `deciding` prompt. */
    claim_token: string | null;
    expires_at: Date | string; created_at: Date | string };
}

export const SLACK_PROMPT_TTL_MS = 24 * 3_600_000;
export const hashSlackActionToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Plain text, never mrkdwn: item labels come from the run and must not format or mention. */
export function renderChecklist(items: SlackProgressRequest["items"]): string {
  return items.map((item) => `${item.done ? "✓" : "○"} ${item.label}`).join("\n");
}

export function promptBlocks(summary: string, kind: "approval" | "opt_in", token: string, note?: string): SlackBlock[] {
  const [yes, no] = kind === "approval" ? [["approve", "Approve"], ["decline", "Decline"]] : [["opt_in", "Use my access once"], ["skip", "Skip"]];
  return [
    { type: "section", text: { type: "plain_text", text: note ? `${summary}\n${note}` : summary } },
    { type: "actions", elements: [
      { type: "button", action_id: `mx:${yes![0]}:${token}`, text: { type: "plain_text", text: yes![1]! }, style: "primary" },
      { type: "button", action_id: `mx:${no![0]}:${token}`, text: { type: "plain_text", text: no![1]! } },
    ] },
    { type: "context", elements: [{ type: "plain_text", text: SLACK_PROMPT_COPY.requesterOnly }] },
  ];
}

/**
 * Spec 2795 B2 (R-S4): `POST /internal/slack/progress`. The first call posts one checklist message in
 * the request's thread; later calls edit it with `chat.update`, at most once per 1.5 s and 40 times.
 * The owner computer chooses no channel, thread or person: they come from the receipt-bound destination.
 */
export function createSlackProgressRoutes(options: SlackAppRouteOptions & { db: Kysely<SlackProgressDatabase>; gate?: MessagingFeatureGate }): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  app.post("/internal/slack/progress", bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "invalid" }, 413) }), async (c) => {
    c.header("Cache-Control", "no-store");
    if (!options.authenticateRuntime || !options.api.updateMessage) return c.json({ error: "unavailable" }, 503);
    const runtime = await options.authenticateRuntime(c);
    if (!runtime || !ActorIdSchema.safeParse(runtime.ownerId).success) return c.json({ error: "forbidden" }, 401);
    let body: unknown;
    try { body = await c.req.json(); } catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      return c.json({ error: "invalid" }, 422);
    }
    const parsed = SlackProgressRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid" }, 422);
    const key = { appId: options.config.appId, teamId: parsed.data.teamId, eventId: parsed.data.eventId };
    const authorized = await authorizeSlackDestination(options, key, runtime.ownerId);
    if (!authorized) return c.json({ error: "forbidden" }, 403);
    const { installed, destination } = authorized;
    // Messaging v2 is per organization; off is 503 (the owner computer keeps working without a checklist).
    if (options.gate && !await options.gate.isEnabled(SLACK_ROUTES_FLAG, installed.organizationId)) return c.json({ error: "unavailable" }, 503);
    const token = decryptSlackToken(installed.encryptedBotToken, options.config.tokenEncryptionKey, `${key.appId}:${key.teamId}`);
    const checklist = renderChecklist(parsed.data.items);
    const at = now();

    const prompt = parsed.data.prompt;
    if (prompt) {
      const actionToken = randomBytes(32).toString("base64url");
      // One prompt per approval, posted as its own thread message so editing it never touches the checklist.
      const inserted = await options.db.insertInto("slack_interaction_prompts").values({ token_hash: hashSlackActionToken(actionToken), app_id: key.appId, team_id: key.teamId,
        event_id: key.eventId, channel_id: destination.channelId, message_ts: null, requester_slack_user: destination.slackUserId, owner_id: runtime.ownerId, kind: prompt.kind,
        chat_id: prompt.chatId, run_id: prompt.runId, approval_id: prompt.approvalId, state: "pending", decision: null, lease_until: null, claim_token: null,
        expires_at: new Date(at.getTime() + SLACK_PROMPT_TTL_MS), created_at: at })
        .onConflict((oc) => oc.columns(["app_id", "team_id", "event_id", "approval_id"]).doNothing()).returning("token_hash").executeTakeFirst();
      if (inserted) {
        try {
          const posted = await options.api.postMessage({ token, channelId: destination.channelId, threadTs: destination.threadTs, text: prompt.summary,
            blocks: promptBlocks(prompt.summary, prompt.kind, actionToken) });
          await options.db.updateTable("slack_interaction_prompts").set({ message_ts: posted.ts }).where("token_hash", "=", inserted.token_hash).execute();
        } catch (error: unknown) {
          console.warn("[slack] approval prompt post failed", error instanceof Error ? error.name : "UnknownError");
          // Only a confirmed "nothing posted" (a refusal or a 429) drops the token so a later poll posts again;
          // an unknown result may have posted live buttons, so its token is kept.
          if (error instanceof SlackApiRateLimitError || (error instanceof SlackApiError && error.confirmedRejection)) {
            await options.db.deleteFrom("slack_interaction_prompts").where("token_hash", "=", inserted.token_hash).where("message_ts", "is", null).execute();
          }
          return c.json({ error: "unavailable" }, 503);
        }
      }
    }

    const claim = await options.db.insertInto("slack_progress_messages").values({ ...{ app_id: key.appId, team_id: key.teamId, event_id: key.eventId },
      message_ts: null, state: "posting", edits: 0, last_edit_at: at, created_at: at })
      .onConflict((oc) => oc.columns(["app_id", "team_id", "event_id"]).doNothing()).returning("event_id").executeTakeFirst();
    if (claim) {
      try {
        const posted = await options.api.postMessage({ token, channelId: destination.channelId, threadTs: destination.threadTs, text: checklist });
        await options.db.updateTable("slack_progress_messages").set({ message_ts: posted.ts, state: "posted" })
          .where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).execute();
        return c.json({ status: "posted" });
      } catch (error: unknown) {
        // A failed or ambiguous first post is never reposted (R-S4: edited in place, never reposted).
        console.warn("[slack] progress post failed", error instanceof Error ? error.name : "UnknownError");
        await options.db.updateTable("slack_progress_messages").set({ state: "failed" })
          .where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).execute();
        return c.json({ error: "unavailable" }, 503);
      }
    }
    // Throttle and cap inside the write itself, so two racing edits cannot both pass.
    const edit = await options.db.updateTable("slack_progress_messages").set({ edits: sql<number>`edits + 1`, last_edit_at: at })
      .where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).where("state", "=", "posted")
      .where("edits", "<", SLACK_CHECKLIST_MAX_EDITS).where("last_edit_at", "<=", new Date(at.getTime() - SLACK_CHECKLIST_MIN_EDIT_MS))
      .returning(["message_ts", "edits"]).executeTakeFirst();
    if (!edit?.message_ts) {
      const row = await options.db.selectFrom("slack_progress_messages").select(["edits", "state"])
        .where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).executeTakeFirst();
      return c.json({ status: row && row.edits >= SLACK_CHECKLIST_MAX_EDITS ? "capped" : "throttled" });
    }
    try {
      await options.api.updateMessage({ token, channelId: destination.channelId, ts: edit.message_ts, text: checklist });
      return c.json({ status: "updated" });
    } catch (error: unknown) {
      console.warn("[slack] progress edit failed", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "unavailable" }, 503);
    }
  });
  return app;
}
