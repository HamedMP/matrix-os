import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import { z } from "zod/v4";
import { SLACK_ACTION_ID, SLACK_PROMPT_COPY } from "@matrix-os/contracts";
import { decryptSlackToken, verifySlackSignature } from "./security.js";
import { SlackAppIdSchema, SlackChannelIdSchema, SlackTeamIdSchema, SlackUserIdSchema, type SlackReplyDestination } from "./types.js";
import type { SlackAppRouteOptions } from "./routes.js";
import type { MessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import { hashSlackActionToken, promptBlocks, type SlackProgressDatabase } from "./progress-routes.js";

export type SlackDecision = "approve" | "decline" | "opt_in" | "skip";
export interface SlackDecisionRelay {
  /** Deliver one decision to the owner computer's canonical approval writer; "already_decided" when another surface won (R-X3). */
  (input: { appId: string; teamId: string; eventId: string; ownerId: string; chatId: string; runId: string; approvalId: string;
    decision: SlackDecision; destination: SlackReplyDestination; signal: AbortSignal }): Promise<"applied" | "already_decided">;
}

const PayloadSchema = z.object({
  type: z.literal("block_actions"),
  api_app_id: SlackAppIdSchema,
  team: z.object({ id: SlackTeamIdSchema }).passthrough(),
  user: z.object({ id: SlackUserIdSchema }).passthrough(),
  channel: z.object({ id: SlackChannelIdSchema }).passthrough().optional(),
  actions: z.array(z.object({ action_id: z.string().max(120) }).passthrough()).min(1).max(5),
}).passthrough();
const LEASE_MS = 30_000;

/**
 * Spec 2795 B2 (R-S5, R-X3): `POST /webhooks/slack/interactions`. Verifies the raw-body signature and app,
 * counts a click only from the requester's own Slack user, records the decision exactly once, and answers
 * 200 inside Slack's 3 s budget. The decision is relayed to the owner computer afterwards; the prompt is
 * edited to its outcome only after the owner confirms, and back to its buttons if the relay fails.
 */
export const SLACK_INTERACTION_FOLLOW_UPS = 256;
export function createSlackInteractionRoutes(options: SlackAppRouteOptions & { db: Kysely<SlackProgressDatabase>; relayDecision: SlackDecisionRelay; gate?: MessagingFeatureGate }) {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  const inFlight = new Set<Promise<void>>();
  let closed = false;

  async function edit(input: { token: string; channelId: string; ts: string | null; text: string; blocks?: ReturnType<typeof promptBlocks> }) {
    if (!input.ts || !options.api.updateMessage) return;
    try { await options.api.updateMessage({ token: input.token, channelId: input.channelId, ts: input.ts, text: input.text, ...(input.blocks ? { blocks: input.blocks } : {}) }); }
    catch (error: unknown) { console.warn("[slack] prompt edit failed", error instanceof Error ? error.name : "UnknownError"); }
  }
  async function ephemeral(token: string, channelId: string, userId: string, text: string) {
    if (!options.api.postEphemeral) return;
    try { await options.api.postEphemeral({ token, channelId, userId, text }); }
    catch (error: unknown) { console.warn("[slack] ephemeral notice failed", error instanceof Error ? error.name : "UnknownError"); }
  }
  /** Bounded: past the cap a click is still recorded, but its Slack follow-up (notice or edit) is skipped. */
  function later(work: () => Promise<void>) {
    if (inFlight.size >= SLACK_INTERACTION_FOLLOW_UPS) { console.warn("[slack] interaction follow-ups at capacity"); return; }
    const task = work().catch((error: unknown) => { console.warn("[slack] interaction follow-up failed", error instanceof Error ? error.name : "UnknownError"); });
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task));
  }

  app.post("/webhooks/slack/interactions", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "invalid" }, 413) }), async (c) => {
    if (closed) return c.json({ error: "unavailable" }, 503);
    const raw = await c.req.text();
    if (!verifySlackSignature({ secret: options.config.signingSecret, body: raw, timestamp: c.req.header("x-slack-request-timestamp"),
      signature: c.req.header("x-slack-signature"), now: now() })) return c.json({ error: "forbidden" }, 401);
    let json: unknown;
    try { json = JSON.parse(new URLSearchParams(raw).get("payload") ?? ""); } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      return c.json({ error: "invalid" }, 422);
    }
    const payload = PayloadSchema.safeParse(json);
    if (!payload.success) return c.json({ error: "invalid" }, 422);
    if (payload.data.api_app_id !== options.config.appId) return c.json({ error: "forbidden" }, 403);
    const action = SLACK_ACTION_ID.exec(payload.data.actions[0]!.action_id);
    if (!action) return c.body(null, 200);
    const decision = action[1] as SlackDecision;
    const actionToken = action[2]!;
    const prompt = await options.db.selectFrom("slack_interaction_prompts").selectAll().where("token_hash", "=", hashSlackActionToken(actionToken)).executeTakeFirst();
    const installed = await options.repository.getInstallation(options.config.appId, payload.data.team.id);
    if (!prompt || !installed || installed.state !== "active" || prompt.team_id !== payload.data.team.id || new Date(prompt.expires_at) <= now()) return c.body(null, 200);
    if (options.gate && !await options.gate.isEnabled("studio_v2_messaging", installed.organizationId)) return c.body(null, 200);
    const token = decryptSlackToken(installed.encryptedBotToken, options.config.tokenEncryptionKey, `${prompt.app_id}:${prompt.team_id}`);
    if (payload.data.user.id !== prompt.requester_slack_user) {
      later(() => ephemeral(token, prompt.channel_id, payload.data.user.id, SLACK_PROMPT_COPY.denied));
      return c.body(null, 200);
    }
    if ((prompt.kind === "approval") !== (decision === "approve" || decision === "decline")) return c.body(null, 200);
    // At capacity the click is refused before anything changes, so the prompt stays answerable and Slack shows a retry.
    if (inFlight.size >= SLACK_INTERACTION_FOLLOW_UPS) return c.json({ error: "unavailable" }, 503);
    // Exactly once: the first click (or a click after an expired relay lease) moves pending to deciding.
    const at = now();
    const claimed = await options.db.updateTable("slack_interaction_prompts").set({ state: "deciding", decision, lease_until: new Date(at.getTime() + LEASE_MS) })
      .where("token_hash", "=", prompt.token_hash)
      .where((eb) => eb.or([eb("state", "=", "pending"), eb.and([eb("state", "=", "deciding"), eb("lease_until", "<", at)])]))
      .returning("token_hash").executeTakeFirst();
    if (!claimed) {
      later(() => ephemeral(token, prompt.channel_id, payload.data.user.id, SLACK_PROMPT_COPY.alreadyDecided));
      return c.body(null, 200);
    }
    later(async () => {
      await edit({ token, channelId: prompt.channel_id, ts: prompt.message_ts, text: `${SLACK_PROMPT_COPY.working}` });
      let outcome: "applied" | "already_decided" | "failed";
      try {
        // The receipt-bound destination names the computer; it must still belong to the prompt's owner.
        const destination = await options.repository.getReplyDestination({ appId: prompt.app_id, teamId: prompt.team_id, eventId: prompt.event_id });
        if (!destination || destination.ownerId !== prompt.owner_id) throw new Error("Slack destination changed");
        outcome = await options.relayDecision({ destination, appId: prompt.app_id, teamId: prompt.team_id, eventId: prompt.event_id, ownerId: prompt.owner_id, chatId: prompt.chat_id, runId: prompt.run_id, approvalId: prompt.approval_id,
          decision, signal: AbortSignal.timeout(LEASE_MS) });
      } catch (error: unknown) {
        console.warn("[slack] decision relay failed", error instanceof Error ? error.name : "UnknownError");
        outcome = "failed";
      }
      if (outcome === "failed") {
        await options.db.updateTable("slack_interaction_prompts").set({ state: "pending", decision: null, lease_until: null })
          .where("token_hash", "=", prompt.token_hash).where("state", "=", "deciding").execute();
        await edit({ token, channelId: prompt.channel_id, ts: prompt.message_ts, text: SLACK_PROMPT_COPY.relayFailed,
          blocks: promptBlocks(SLACK_PROMPT_COPY.relayFailed, prompt.kind, actionToken) });
        return;
      }
      await options.db.updateTable("slack_interaction_prompts").set({ state: "decided", lease_until: null }).where("token_hash", "=", prompt.token_hash).execute();
      const label = outcome === "already_decided" ? SLACK_PROMPT_COPY.alreadyDecided
        : { approve: SLACK_PROMPT_COPY.approved, decline: SLACK_PROMPT_COPY.declined, opt_in: SLACK_PROMPT_COPY.optedIn, skip: SLACK_PROMPT_COPY.skipped }[decision];
      await edit({ token, channelId: prompt.channel_id, ts: prompt.message_ts, text: label });
    });
    return c.body(null, 200);
  });
  return Object.assign(app, {
    async shutdown() { closed = true; await Promise.allSettled([...inFlight]); },
  });
}
