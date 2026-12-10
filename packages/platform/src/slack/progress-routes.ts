import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Kysely } from "kysely";
import { matrixChatHandoffUrl, SLACK_ACTION_ID, SLACK_CHECKLIST_MAX_EDITS, SLACK_CHECKLIST_MIN_EDIT_MS, SLACK_PROMPT_COPY, SlackProgressRequestSchema, type SlackProgressRequest } from "@matrix-os/contracts";
import { authorizeSlackDestination } from "./destination-authority.js";
import { decryptSlackToken } from "./security.js";
import { ActorIdSchema, type SlackBlock, type SlackReplyDestination } from "./types.js";
import { SlackApiError, SlackApiRateLimitError } from "./api.js";
import { SLACK_ROUTES_FLAG, type MessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import type { SlackAppRouteOptions } from "./routes.js";

export interface SlackProgressDatabase {
  slack_progress_messages: { app_id: string; team_id: string; event_id: string; message_ts: string | null; state: "posting" | "posted" | "failed";
    edits: number; last_edit_at: Date | string; created_at: Date | string };
  slack_interaction_prompts: { token_hash: string; app_id: string; team_id: string; event_id: string; channel_id: string; message_ts: string | null;
    requester_slack_user: string; owner_id: string; kind: "approval" | "opt_in"; chat_id: string; run_id: string; approval_id: string;
    allowed_decisions: ("approve"|"decline")[] | null;
    state: "pending" | "deciding" | "decided"; decision: "approve" | "decline" | "opt_in" | "skip" | null; lease_until: Date | string | null;
    /** Names the one relay attempt that may settle a `deciding` prompt. */
    claim_token: string | null;
    expires_at: Date | string; created_at: Date | string;
    /** A posted prompt has a thread timestamp. A posted private handoff has no thread timestamp. */
    post_state: "unsent" | "posting" | "posted" | null; post_lease_until: Date | string | null };
}

const PROMPT_POST_LEASE_MS = 30_000;
const PROMPT_LOOKUP_PAGES = 3;
type AuthorityResult = "allowed" | "forbidden" | "unavailable";
type VerifyProgressAuthority = (audience: "thread" | "private") => Promise<AuthorityResult>;
export const SLACK_PROMPT_TTL_MS = 24 * 3_600_000;
export const hashSlackActionToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Plain text, never mrkdwn: item labels come from the run and must not format or mention. */
export function renderChecklist(items: SlackProgressRequest["items"]): string {
  return items.map((item) => `${item.done ? "✓" : "○"} ${item.label}`).join("\n");
}

export function promptBlocks(summary: string, kind: "approval" | "opt_in", token: string,
  allowed: readonly ("approve" | "decline")[], chatUrl: string): SlackBlock[] {
  const elements: Extract<SlackBlock, { type: "actions" }>["elements"] = [];
  if (kind === "opt_in" || allowed.includes("approve")) {
    elements.push({ type: "button", action_id: `mx:${kind === "opt_in" ? "opt_in" : "approve"}:${token}`,
      text: { type: "plain_text", text: kind === "opt_in" ? "Use my access once" : "Approve" }, style: "primary" });
  }
  if (kind === "opt_in" || allowed.includes("decline")) {
    elements.push({ type: "button", action_id: `mx:${kind === "opt_in" ? "skip" : "decline"}:${token}`,
      text: { type: "plain_text", text: kind === "opt_in" ? "Skip" : "Decline" } });
  }
  if (!elements.length) {
    elements.push({ type: "button", action_id: "matrix_open_approval", text: { type: "plain_text", text: "Open Matrix Chat" }, url: chatUrl });
  }
  return [
    { type: "section", text: { type: "plain_text", text: summary } },
    { type: "actions", elements },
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
  async function ensurePrompt(prompt: NonNullable<SlackProgressRequest["prompt"]>, destination: SlackReplyDestination, botUserId: string,
    token: string, at: Date, verifyAuthority: VerifyProgressAuthority): Promise<AuthorityResult> {
    const { appId, teamId, eventId, channelId, threadTs } = destination;
    const actionToken = randomBytes(32).toString("base64url");
    const actionHash = hashSlackActionToken(actionToken);
    const table = "slack_interaction_prompts";
    // The row and approval identity survive a crash before any attempt is made. The token for that
    // attempt is written only as a hash, in the same statement that takes the posting lease.
    const inserted = await options.db.insertInto(table).values({ token_hash: actionHash, app_id: appId, team_id: teamId,
      event_id: eventId, channel_id: channelId, message_ts: null, requester_slack_user: destination.slackUserId, owner_id: destination.ownerId, kind: prompt.kind,
      chat_id: prompt.chatId, run_id: prompt.runId, approval_id: prompt.approvalId, allowed_decisions: prompt.allowedDecisions ?? null, state: "pending", decision: null, lease_until: null, claim_token: null,
      post_state: "unsent", post_lease_until: null, expires_at: new Date(at.getTime() + SLACK_PROMPT_TTL_MS), created_at: at })
      .onConflict((oc) => oc.columns(["app_id", "team_id", "event_id", "approval_id"]).doNothing()).returningAll().executeTakeFirst();
    const row = inserted ?? await options.db.selectFrom(table).selectAll()
      .where("app_id", "=", appId).where("team_id", "=", teamId).where("event_id", "=", eventId).where("approval_id", "=", prompt.approvalId).executeTakeFirst();
    if (!row || row.message_ts || row.post_state === "posted" || row.state !== "pending" || new Date(row.expires_at) <= at) return "allowed";
    if (row.chat_id !== prompt.chatId || row.run_id !== prompt.runId || row.kind !== prompt.kind || row.owner_id !== destination.ownerId
      || row.requester_slack_user !== destination.slackUserId || row.channel_id !== channelId) return "unavailable";

    const unsent = row.post_state === "unsent";
    const postingHash = unsent ? actionHash : row.token_hash;
    const leaseUntil = new Date(at.getTime() + PROMPT_POST_LEASE_MS);
    const posting = await options.db.updateTable(table).set({
      token_hash: postingHash, post_state: "posting", post_lease_until: leaseUntil,
    }).where("token_hash", "=", row.token_hash).where("state", "=", "pending").where("message_ts", "is", null)
      .where("post_state", row.post_state === null ? "is" : "=", row.post_state)
      .where((eb) => eb.or([eb("post_lease_until", "is", null), eb("post_lease_until", "<=", at)]))
      .returning("token_hash").executeTakeFirst();
    if (!posting) return "allowed";

    const settlePost = options.db.updateTable(table).where("token_hash", "=", postingHash).where("post_state", "=", "posting")
      .where("post_lease_until", "=", leaseUntil).where("message_ts", "is", null);
    const authority = await verifyAuthority("thread");
    const remaining = leaseUntil.getTime() - now().getTime();
    if (authority !== "allowed" || remaining <= 0) {
      await settlePost.set({ post_state: unsent ? "unsent" : "posting", post_lease_until: null }).execute();
      return authority === "allowed" ? "unavailable" : authority;
    }
    let messageTs: string | null;
    try {
      if (destination.scopeId && row.kind === "approval" && !row.allowed_decisions?.length) {
        const handoff = await sendPromptHandoff(destination, row.chat_id, postingHash, leaseUntil, token, verifyAuthority);
        if (handoff !== "allowed") return handoff;
        messageTs = null;
      } else if (unsent) {
        const posted = await options.api.postMessage({ token, channelId, threadTs, text: prompt.summary,
          blocks: promptBlocks(prompt.summary, prompt.kind, actionToken, row.allowed_decisions ?? [], matrixChatHandoffUrl(options.config.publicBaseUrl, prompt.chatId)), signal: AbortSignal.timeout(Math.min(remaining, 10_000)) });
        messageTs = posted.ts;
      } else {
        messageTs = await findPostedPrompt({ token, channelId, threadTs, botUserId, tokenHash: postingHash }).catch((error: unknown) => {
          console.warn("[slack] approval prompt lookup unavailable", error instanceof Error ? error.name : "UnknownError");
          return null;
        });
        if (!messageTs) {
          const handoff = await sendPromptHandoff(destination, row.chat_id, postingHash, leaseUntil, token, verifyAuthority);
          if (handoff !== "allowed") return handoff;
        }
      }
    } catch (error: unknown) {
      console.warn("[slack] approval prompt delivery unavailable", error instanceof Error ? error.name : "UnknownError");
      if (error instanceof SlackApiRateLimitError || (unsent && error instanceof SlackApiError && error.confirmedRejection)) {
        await settlePost.set({ post_state: unsent ? "unsent" : "posting",
          post_lease_until: error instanceof SlackApiRateLimitError ? new Date(now().getTime() + error.retryAfterSeconds * 1_000) : null }).execute();
      }
      return "unavailable";
    }
    // A settled handoff is a private message, so there is no thread message timestamp to edit.
    await settlePost.set({ message_ts: messageTs, post_state: "posted", post_lease_until: null }).execute();
    return "allowed";
  }

  async function sendPromptHandoff(destination: SlackReplyDestination, chatId: string, tokenHash: string, leaseUntil: Date,
    token: string, verifyAuthority: VerifyProgressAuthority): Promise<AuthorityResult> {
    const { slackUserId, organizationId } = destination;
    const url = matrixChatHandoffUrl(options.config.publicBaseUrl, chatId);
    if (options.gate && !await options.gate.isEnabled(SLACK_ROUTES_FLAG, organizationId)) return "unavailable";
    const current = await options.db.selectFrom("slack_interaction_prompts").select("token_hash")
      .where("token_hash", "=", tokenHash).where("state", "=", "pending").where("post_state", "=", "posting")
      .where("post_lease_until", "=", leaseUntil).where("expires_at", ">", now()).executeTakeFirst();
    if (!current) return "unavailable";
    // The thread lookup can outlast an unlink or reinstall. Recheck before addressing the requester.
    const authority = await verifyAuthority("private");
    if (authority !== "allowed") return authority;
    const remaining = leaseUntil.getTime() - now().getTime();
    if (remaining <= 0) return "unavailable";
    // Keep an ambiguous original post's buttons valid. The handoff can only open the same canonical Chat.
    await options.api.postMessage({ token, channelId: slackUserId, text: `Your Matrix request needs your decision. ${url}`,
      blocks: [{ type: "actions", elements: [{ type: "button", action_id: "matrix_open_approval",
        text: { type: "plain_text", text: "Open Matrix Chat" }, url }] }], signal: AbortSignal.timeout(remaining) });
    return "allowed";
  }

  async function findPostedPrompt(input: { token: string; channelId: string; threadTs: string; botUserId: string; tokenHash: string }): Promise<string | null> {
    let cursor: string | undefined;
    const signal = AbortSignal.timeout(10_000);
    for (let count = 0; count < PROMPT_LOOKUP_PAGES; count++) {
      const page = await options.api.replies({ token: input.token, channelId: input.channelId, ts: input.threadTs, cursor, includeActionIds: true, signal });
      const found = page.messages.find((message) => message.user === input.botUserId && message.actionIds?.some((actionId) => {
        const match = SLACK_ACTION_ID.exec(actionId);
        return match && hashSlackActionToken(match[2]!) === input.tokenHash;
      }));
      if (found) return found.ts;
      if (!page.nextCursor || cursor === page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return null;
  }

  app.on("POST", ["/internal/slack/progress", "/internal/slack/progress/approval"], bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "invalid" }, 413) }), async (c) => {
    c.header("Cache-Control", "no-store");
    const authenticate = options.authenticateScopedRuntime;
    if (!authenticate || !options.api.updateMessage) return c.json({ error: "unavailable" }, 503);
    const runtime = await authenticate(c);
    if (!runtime || !ActorIdSchema.safeParse(runtime.ownerId).success) return c.json({ error: "forbidden" }, 401);
    let body: unknown;
    try { body = await c.req.json(); } catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      return c.json({ error: "invalid" }, 422);
    }
    const parsed = SlackProgressRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid" }, 422);
    const key = { appId: options.config.appId, teamId: parsed.data.teamId, eventId: parsed.data.eventId };
    const authorized = await authorizeSlackDestination(options, key, runtime.ownerId, undefined, { runtimeId: runtime.runtimeId });
    if (!authorized) return c.json({ error: "forbidden" }, 403);
    const { installed, destination } = authorized;
    // Messaging v2 is per organization; off is 503 (the owner computer keeps working without a checklist).
    if (options.gate && !await options.gate.isEnabled(SLACK_ROUTES_FLAG, installed.organizationId)) return c.json({ error: "unavailable" }, 503);
    const token = decryptSlackToken(installed.encryptedBotToken, options.config.tokenEncryptionKey, `${key.appId}:${key.teamId}`);
    const verifyAuthority: VerifyProgressAuthority = async (audience) => {
      try {
        const live = await authorizeSlackDestination(options, key, runtime.ownerId, undefined, {
          runtimeId: runtime.runtimeId,
          verify: async (current) => {
            if (JSON.stringify(current.destination) !== JSON.stringify(destination)) return false;
            if (audience === "thread") {
              const channel = await options.api.conversationInfo({ token, channelId: destination.channelId });
              if (!channel.canAccess || channel.isExternalShared) return false;
            }
            const principal = await authenticate(c);
            return principal?.runtimeId === runtime.runtimeId && principal.ownerId === runtime.ownerId;
          },
        });
        return live ? "allowed" : "forbidden";
      } catch (error: unknown) {
        console.warn("[slack] progress authority unavailable", error instanceof Error ? error.name : "UnknownError");
        return "unavailable";
      }
    };
    const refuse = (error: Exclude<AuthorityResult, "allowed">) => c.json({ error }, error === "forbidden" ? 403 : 503);
    const checklist = renderChecklist(parsed.data.items);
    const at = now();

    const prompt = parsed.data.prompt;
    if (prompt) {
      const authority = await ensurePrompt(prompt, destination, installed.botUserId, token, at, verifyAuthority);
      if (authority !== "allowed") return refuse(authority);
    }

    const claim = await options.db.insertInto("slack_progress_messages").values({ ...{ app_id: key.appId, team_id: key.teamId, event_id: key.eventId },
      message_ts: null, state: "posting", edits: 0, last_edit_at: at, created_at: at })
      .onConflict((oc) => oc.columns(["app_id", "team_id", "event_id"]).doNothing()).returning("event_id").executeTakeFirst();
    if (claim) {
      const authority = await verifyAuthority("thread");
      if (authority !== "allowed") {
        // The provider was never called, so a later valid update can take the first posting claim.
        await options.db.deleteFrom("slack_progress_messages").where("app_id", "=", key.appId).where("team_id", "=", key.teamId)
          .where("event_id", "=", key.eventId).where("state", "=", "posting").where("last_edit_at", "=", at).execute();
        return refuse(authority);
      }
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
    const authority = await verifyAuthority("thread");
    if (authority !== "allowed") return refuse(authority);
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
